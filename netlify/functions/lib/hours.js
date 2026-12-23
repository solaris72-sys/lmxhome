import crypto from "node:crypto";
import { getStore } from "@netlify/blobs";

// Hours: a punch clock. Each block is { id, cat, start, end } (ISO times; end null while it's running).
// Starting something ends whatever was running, so the blocks never overlap.

const KEY = "hours.json";
const TZ = "America/Los_Angeles";
const LONG_MS = 12 * 3600e3; // a block longer than this is flagged to check (likely a forgotten clock-out)

export const DEFAULT_CATS = [
  { id: "shop", name: "Shop", words: ["shop", "woodshop", "workshop", "wood shop"] },
  { id: "computer", name: "Computer", words: ["computer", "laptop", "desk", "office", "email", "emails"] },
  { id: "errands", name: "Errands", words: ["errand", "errands"] },
];

const store = () => getStore({ name: "home", consistency: "strong" });

export async function loadHours() {
  const data = (await store().get(KEY, { type: "json" })) || {};
  data.cats ||= DEFAULT_CATS.map((c) => ({ ...c, words: [...c.words] }));
  data.blocks ||= [];
  if (!data.key) {
    data.key = newKey();
    await saveHours(data);
  }
  return data;
}

export const saveHours = (data) => store().setJSON(KEY, data);
export const newKey = () => crypto.randomBytes(18).toString("base64url");
const newId = () => crypto.randomUUID().replace(/-/g, "").slice(0, 12);

export function keyMatches(data, given) {
  const a = Buffer.from(String(given || ""));
  const b = Buffer.from(data.key || "");
  return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
}

// ── Time in Taylor's time zone ──

function zoned(date) {
  const p = {};
  for (const { type, value } of new Intl.DateTimeFormat("en-US", {
    timeZone: TZ, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
  }).formatToParts(date)) p[type] = Number(value);
  return p;
}

// The moment that is y-mo-d h:mi on the clock in Los Angeles
export function fromLocal(y, mo, d, h = 0, mi = 0) {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const offset = (t) => {
    const p = zoned(new Date(t));
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(t / 1000) * 1000;
  };
  let t = guess - offset(guess);
  const second = offset(t);
  if (guess - second !== t) t = guess - second;
  return new Date(t);
}

const startOfDay = (date) => { const p = zoned(date); return fromLocal(p.year, p.month, p.day); };

export const clock = (iso) => new Date(iso).toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" });

export function duration(ms) {
  const mins = Math.max(0, Math.round(ms / 60000));
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (!h) return `${m} min`;
  return m ? `${h} hour${h === 1 ? "" : "s"} ${m} min` : `${h} hour${h === 1 ? "" : "s"}`;
}

const hoursText = (ms) => {
  const h = Math.round(ms / 36e4) / 10; // tenths of an hour
  return `${h} hour${h === 1 ? "" : "s"}`;
};

// Time worked between from and to (ms), running block counted up to now
export function workedBetween(blocks, from, to, now = new Date()) {
  let total = 0;
  for (const b of blocks) {
    const s = Math.max(Date.parse(b.start), from.getTime());
    const e = Math.min(b.end ? Date.parse(b.end) : now.getTime(), to.getTime());
    if (e > s) total += e - s;
  }
  return total;
}

// ── Understanding what was said ──

const OFF = /\b(off|done|stop|stopping|stopped|finished|finish|quit|quitting|end|ending|break|lunch|clock(ing|ed)? out|punch(ing|ed)? out|sign(ing|ed)? out|log(ging|ged)? out|home for the day)\b/;
const STATUS = /^(status|hours|how many hours|what am i (on|doing)|what('s| is) running)$/;
const FILLER = /\b(clock(ing|ed)? in|punch(ing|ed)? in|start(ing|ed)?|begin(ning)?|now|i'?m|i am|im|working|work|doing|going|to|at|on|in|the|a|some|for|of|my|back|is|it|time)\b/g;

const clean = (s) => String(s || "").toLowerCase().replace(/[“”"!?,;]/g, " ").replace(/\.(?!\d)/g, " ").replace(/\s+/g, " ").trim();
const hasWord = (text, w) => new RegExp(`(^|\\s)${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\s|$)`).test(text);

// "7:45", "7:45 am", "at 8", "8 pm", "20 minutes ago", "an hour ago": the moment meant, or null
function takeTime(text, now) {
  const ago = /\b(\d+|a|an|half an?)\s*(minutes?|mins?|hours?|hrs?)\s+ago\b/.exec(text);
  if (ago) {
    const n = /half/.test(ago[1]) ? 0.5 : /^an?$/.test(ago[1]) ? 1 : Number(ago[1]);
    const ms = /^h/.test(ago[2]) ? n * 3600e3 : n * 60e3;
    return { at: new Date(now.getTime() - ms), rest: text.replace(ago[0], " ") };
  }
  const re = /\b(?:(at|since|from|started at|starting at)\s+)?(\d{1,2})(?::(\d{2}))?\s*(a\.?\s?m\.?|p\.?\s?m\.?)?(?=\s|$)/;
  const m = re.exec(text);
  if (!m || !(m[1] || m[3] || m[4])) return { at: null, rest: text };
  let h = Number(m[2]);
  const mi = Number(m[3] || 0);
  if (h > 23 || mi > 59) return { at: null, rest: text };
  const ampm = m[4] ? (m[4][0] === "p" ? "pm" : "am") : null;
  if (ampm) { h = h % 12 + (ampm === "pm" ? 12 : 0); }
  // Latest time on the clock that isn't in the future (today or yesterday; "7:45" can be morning or evening)
  const candidates = [];
  const today = zoned(now);
  for (const back of [0, 1]) {
    const day = new Date(fromLocal(today.year, today.month, today.day, 12).getTime() - back * 864e5);
    const p = zoned(day);
    const hours = ampm || h > 12 || h === 0 ? [h] : [h, h + 12 === 24 ? 12 : h + 12];
    for (const hh of hours) candidates.push(fromLocal(p.year, p.month, p.day, hh, mi));
  }
  const past = candidates.filter((d) => d.getTime() <= now.getTime() + 2 * 60e3).sort((a, b) => b - a);
  return { at: past[0] || null, rest: text.replace(m[0], " ") };
}

export function parse(raw, cats, now = new Date()) {
  let text = clean(raw);
  if (!text) return { type: "error", message: "Say what you’re working on, like shop, or say off." };
  if (STATUS.test(text)) return { type: "status" };
  const { at, rest } = takeTime(text, now);
  text = rest.replace(/\s+/g, " ").trim();

  // "done with the shop" is clocking out, so check that before the categories
  if (OFF.test(text)) return { type: "off", at };
  for (const c of cats) {
    if ([c.id, c.name.toLowerCase(), ...(c.words || [])].some((w) => hasWord(text, w))) return { type: "start", cat: c.id, at };
  }

  // Anything else becomes a new category: "lumber delivery" → Lumber Delivery
  const name = text.replace(FILLER, " ").replace(/[^a-z0-9' -]/g, " ").replace(/\s+/g, " ").trim();
  if (!name) return { type: "error", message: "I didn’t catch what you’re working on. Say shop, computer, errands, or off." };
  if (name.split(" ").length > 3 || name.length > 28) return { type: "error", message: `“${raw}” is too long for a category. Say one to three words, like shop.` };
  return { type: "start", newCat: name.replace(/\b\w/g, (c) => c.toUpperCase()), at };
}

// ── Punching ──

const catName = (data, id) => data.cats.find((c) => c.id === id)?.name || id;

function todayLine(data, now) {
  return `${hoursText(workedBetween(data.blocks, startOfDay(now), now, now))} today.`;
}

// Applies what was said to data (changing it) and returns { ok, reply } to show or speak
export function punch(data, raw, now = new Date()) {
  const cmd = parse(raw, data.cats, now);
  if (cmd.type === "error") return { ok: false, reply: cmd.message };
  const open = data.blocks.find((b) => !b.end);

  if (cmd.type === "status") {
    if (!open) return { ok: true, reply: `You’re clocked out. ${todayLine(data, now)}` };
    return { ok: true, reply: `On ${catName(data, open.cat)} since ${clock(open.start)}, ${duration(now - Date.parse(open.start))}. ${todayLine(data, now)}` };
  }

  const at = cmd.at || now;
  if (open && at < Date.parse(open.start)) {
    return { ok: false, reply: `That’s before your ${catName(data, open.cat)} block started at ${clock(open.start)}. Fix it on LMX Home instead.` };
  }
  const notes = [];
  const close = () => {
    if (!open) return;
    open.end = at.toISOString();
    const ms = at - Date.parse(open.start);
    if (ms < 60e3) data.blocks.splice(data.blocks.indexOf(open), 1); // started by mistake: drop it
    else if (ms > LONG_MS) { open.check = true; notes.push(`Your ${catName(data, open.cat)} block ran ${duration(ms)}, so check its end time on LMX Home.`); }
    return ms;
  };

  if (cmd.type === "off") {
    if (!open) return { ok: false, reply: `You weren’t clocked in. ${todayLine(data, now)}` };
    const ms = close();
    const what = ms < 60e3 ? `Cancelled ${catName(data, open.cat)}, it was under a minute.` : `Clocked out of ${catName(data, open.cat)} at ${clock(at)} after ${duration(ms)}.`;
    return { ok: true, reply: [what, ...notes, todayLine(data, now)].join(" ") };
  }

  let cat = cmd.cat;
  if (cmd.newCat) {
    cat = cmd.newCat.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || newId();
    if (!data.cats.some((c) => c.id === cat)) {
      data.cats.push({ id: cat, name: cmd.newCat, words: [cmd.newCat.toLowerCase()] });
      notes.push(`Added ${cmd.newCat} as a new category.`);
    }
  }
  if (open && open.cat === cat && !cmd.at) {
    return { ok: true, reply: `Already on ${catName(data, cat)} since ${clock(open.start)}, ${duration(now - Date.parse(open.start))}.` };
  }
  let ended = "";
  if (open) {
    const ms = close();
    if (ms >= 60e3) ended = `Ended ${catName(data, open.cat)} after ${duration(ms)}.`;
  }
  data.blocks.push({ id: newId(), cat, start: at.toISOString(), end: null });
  data.blocks.sort((a, b) => a.start.localeCompare(b.start));
  return { ok: true, reply: [`${catName(data, cat)} started at ${clock(at)}.`, ended, ...notes].filter(Boolean).join(" ") };
}

// Changing a block from the page: new start, end (null = still running, only for the latest) or category
export function editBlock(data, id, changes, now = new Date()) {
  const b = data.blocks.find((x) => x.id === id);
  if (!b) return "That block is gone. Refresh the page.";
  const start = changes.start ? new Date(changes.start) : new Date(b.start);
  const end = changes.end === null ? null : changes.end ? new Date(changes.end) : b.end ? new Date(b.end) : null;
  if (isNaN(start) || (end && isNaN(end))) return "That time doesn’t look right.";
  if (start > now || (end && end > new Date(now.getTime() + 60e3))) return "Times can’t be in the future.";
  if (end && end <= start) return "The end has to be after the start.";
  const cat = changes.cat && data.cats.some((c) => c.id === changes.cat) ? changes.cat : b.cat;
  const others = data.blocks.filter((x) => x !== b);
  if (!end && others.some((x) => x.start > b.start || !x.end)) return "Only the latest block can be left running.";
  for (const o of others) {
    const os = Date.parse(o.start);
    const oe = o.end ? Date.parse(o.end) : now.getTime();
    if (start < oe && (end ? end.getTime() : now.getTime()) > os) return `That overlaps ${catName(data, o.cat)} at ${clock(o.start)}.`;
  }
  b.start = start.toISOString();
  b.end = end ? end.toISOString() : null;
  b.cat = cat;
  delete b.check;
  data.blocks.sort((x, y) => x.start.localeCompare(y.start));
  return null;
}
