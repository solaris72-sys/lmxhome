import { requireAuth } from "./lib/auth.js";
import { json } from "./lib/http.js";
import { loadHours } from "./lib/hours.js";
import { loadMarketing, saveMarketing, loadSearch, refreshSearch, searchSetup, newId } from "./lib/marketing.js";

// The Marketing page (logged in).
// GET: terms with their search numbers, inquiries, platform numbers. ?refresh=1 fetches Google, Bing and the site again
// POST { action, ... }: addTerm, editTerm, removeTerm, addInquiry, removeInquiry, addSnapshot, removeSnapshot

const STOP = new Set(["a", "an", "the", "for", "of", "and", "in", "near", "me", "to", "with"]);
const stem = (w) => w.replace(/(ies)$/, "y").replace(/(es|s)$/, "").replace(/ing$/, "");
const wordsOf = (s) => String(s).toLowerCase().replace(/[^a-z0-9' ]+/g, " ").split(" ").filter((w) => w && !STOP.has(w)).map(stem);

// A search matches a term when it contains every word of the term ("custom dining table berkeley" matches "dining table")
function matches(termWords, query) {
  const q = wordsOf(query);
  return termWords.every((w) => q.some((x) => x === w || (w.length > 3 && x.startsWith(w))));
}

function sumRows(rows) {
  const t = { impressions: 0, clicks: 0, posWeighted: 0 };
  for (const r of rows) { t.impressions += r.impressions; t.clicks += r.clicks; t.posWeighted += (r.position || 0) * r.impressions; }
  return { impressions: t.impressions, clicks: t.clicks, position: t.impressions ? Math.round((t.posWeighted / t.impressions) * 10) / 10 : null };
}

function termStats(terms, search) {
  const engines = ["google", "bing"].filter((e) => search?.[e]);
  const used = new Set();
  const out = terms.map((t) => {
    const w = wordsOf(t.phrase);
    const row = { ...t, engines: {} };
    for (const e of engines) {
      const now = search[e].now.filter((r) => matches(w, r.query));
      const before = search[e].before.filter((r) => matches(w, r.query));
      now.forEach((r) => used.add(e + "|" + r.query));
      row.engines[e] = { ...sumRows(now), before: sumRows(before), queries: now.sort((a, b) => b.impressions - a.impressions).slice(0, 8).map((r) => ({ query: r.query, impressions: r.impressions, clicks: r.clicks, position: Math.round(r.position * 10) / 10 })) };
    }
    if (search?.pages) {
      // The words in order, at most two other words between them ("custom walnut dining table" has "custom dining table")
      const safe = w.map((x) => x.replace(/[^a-z0-9]/g, "")).filter(Boolean);
      const near = new RegExp(`\\b${safe.join("[a-z']*(?:[^a-z0-9]+[a-z0-9']+){0,2}?[^a-z0-9]+")}`);
      row.pages = Object.keys(search.pages).filter((p) => near.test(search.pages[p]));
    }
    return row;
  });
  // Searches that find the site but aren't covered by any term: ideas for new terms
  const other = [];
  for (const e of engines) {
    for (const r of search[e].now) if (!used.has(e + "|" + r.query)) other.push({ engine: e, query: r.query, impressions: r.impressions, clicks: r.clicks, position: Math.round(r.position * 10) / 10 });
  }
  other.sort((a, b) => b.impressions - a.impressions);
  return { terms: out, otherSearches: other.slice(0, 40) };
}

const clean = (s, n = 120) => String(s || "").replace(/\s+/g, " ").trim().slice(0, n);

export default async (req) => {
  const unauthorized = requireAuth(req);
  if (unauthorized) return unauthorized;
  const data = await loadMarketing();

  const view = async (refresh) => {
    let search = await loadSearch();
    // Fresh numbers when asked, or when the last fetch is over 12 hours old
    if (refresh || !search || Date.now() - Date.parse(search.fetchedAt) > 12 * 3600e3) search = await refreshSearch();
    const { terms, otherSearches } = termStats(data.terms, search);
    const hours = await loadHours();
    return json({
      terms, otherSearches, inquiries: data.inquiries, snapshots: data.snapshots,
      search: { fetchedAt: search?.fetchedAt, errors: search?.errors || {}, setup: searchSetup(), range: search?.google?.range, pages: Object.keys(search?.pages || {}).length },
      siriKey: hours.key,
    });
  };

  if (req.method === "GET") return view(new URL(req.url).searchParams.get("refresh") === "1");
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  let body;
  try { body = await req.json(); } catch { return json({ error: "Invalid request" }, 400); }
  const a = body.action;

  if (a === "addTerm") {
    const phrase = clean(body.phrase, 80).toLowerCase();
    if (!phrase) return json({ error: "Type a search phrase first." }, 400);
    if (data.terms.some((t) => t.phrase === phrase)) return json({ error: "That phrase is already on the list." }, 400);
    data.terms.push({ id: newId(), phrase, theme: clean(body.theme, 40) || "Other", added: new Date().toISOString().slice(0, 10) });
  } else if (a === "editTerm") {
    const t = data.terms.find((x) => x.id === body.id);
    if (!t) return json({ error: "That term is gone. Refresh the page." }, 400);
    if (body.phrase != null) t.phrase = clean(body.phrase, 80).toLowerCase() || t.phrase;
    if (body.theme != null) t.theme = clean(body.theme, 40) || t.theme;
    if (body.note != null) t.note = clean(body.note, 300);
  } else if (a === "removeTerm") {
    data.terms = data.terms.filter((x) => x.id !== body.id);
  } else if (a === "addInquiry") {
    const at = body.at ? new Date(body.at) : new Date();
    if (isNaN(at)) return json({ error: "That date doesn’t look right." }, 400);
    data.inquiries.push({ id: newId(), at: at.toISOString(), source: clean(body.source, 30) || "unknown", channel: clean(body.channel, 20) || "call", about: clean(body.about), note: clean(body.note, 300), by: "page" });
    data.inquiries.sort((x, y) => x.at.localeCompare(y.at));
  } else if (a === "removeInquiry") {
    data.inquiries = data.inquiries.filter((x) => x.id !== body.id);
  } else if (a === "addSnapshot") {
    const values = {};
    for (const [k, v] of Object.entries(body.values || {})) if (v !== "" && v != null && !isNaN(Number(v))) values[k] = Number(v);
    if (!Object.keys(values).length) return json({ error: "Fill in at least one number." }, 400);
    data.snapshots.push({ id: newId(), platform: clean(body.platform, 20), date: clean(body.date, 10) || new Date().toISOString().slice(0, 10), window: clean(body.window, 40), values });
    data.snapshots.sort((x, y) => x.date.localeCompare(y.date));
  } else if (a === "removeSnapshot") {
    data.snapshots = data.snapshots.filter((x) => x.id !== body.id);
  } else {
    return json({ error: "Unknown change" }, 400);
  }
  await saveMarketing(data);
  return view(false);
};
