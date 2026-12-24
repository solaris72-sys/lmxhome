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

const clean = (s) => String(s || "").toLowerCase().replace(/[‘’]/g, "'").replace(/[“”"!?,;]/g, " ").replace(/\.(?!\d)/g, " ").replace(/\s+/g, " ").trim();
const hasWord = (text, w) => new RegExp(`(^|\\s)${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\s|$)`).test(text);

// "7:45", "7:45 am", "at 8", "8 pm", "20 minutes ago", "an hour ago": the moment meant, or null
function takeTime(text, now) {
  const ago = /\b(\d+|a|an|half an?)\s*(minutes?|mins?|hours?|hrs?)\s+ago\b/.exec(text);
  if (ago) {
    const n = /half/.test(ago[1]) ? 0.5 : /^an?$/.test(ago[1]) ? 1 : Number(ago[1]);
    const ms = /^h/.test(ago[2]) ? n * 3600e3 : n * 60e3;
    return { at: new Date(now.getTime() - ms), rest: text.replace(ago[0], " ") };
  }
  const re = /\b(?:(at|since|from|around)\s+)?(\d{1,2})(?::(\d{2}))?\s*(a\.?\s?m\.?|p\.?\s?m\.?)?(?=\s|$)/;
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

// Voice fixes: "undo", "that was errands", "started at 7:30", "ended at 4:15"
const UNDO = /^(undo|cancel|undo (that|it|last|the last( one| punch)?)|cancel (that|it|last|the last( one| punch)?)|scratch that|never ?mind|oops|delete (that|it|the last( one| punch)?))$/;
const RECAT = /^(that was|that's|that is|it was|it's|this is|no it was|actually it was|actually|change (it|that|this) to|make (it|that|this)|switch (it|that|this) to|correction)\s+(.+)$/;
const START_FIX = /^(i )?(started|began|got started|start time( was)?|start was)( around)?$/;
const END_FIX = /^(i )?(ended|stopped|finished|quit|left|got done|end time( was)?|clocked out)( around)?$/;

// A category from what was said: an existing one, a new name, or a problem
function resolveCat(text, cats, raw) {
  for (const c of cats) {
    if ([c.id, c.name.toLowerCase(), ...(c.words || [])].some((w) => hasWord(text, w))) return { cat: c.id };
  }
  // Anything else becomes a new category: "lumber delivery" → Lumber Delivery
  const name = text.replace(FILLER, " ").replace(/[^a-z0-9' -]/g, " ").replace(/\s+/g, " ").trim();
  if (!name) return { error: "I didn’t catch what you’re working on. Say shop, computer, errands, or off." };
  if (name.split(" ").length > 3 || name.length > 28) return { error: `“${raw}” is too long for a category. Say one to three words, like shop.` };
  return { newCat: name.replace(/\b\w/g, (c) => c.toUpperCase()) };
}

export function parse(raw, cats, now = new Date()) {
  let text = clean(raw);
  if (!text) return { type: "error", message: "Say what you’re working on, like shop, or say off." };
  if (STATUS.test(text)) return { type: "status" };
  if (UNDO.test(text)) return { type: "undo" };
  const recat = RECAT.exec(text);
  if (recat) {
    const r = resolveCat(recat[recat.length - 1], cats, raw);
    return r.error ? { type: "error", message: r.error } : { type: "recat", ...r };
  }

  const { at, rest } = takeTime(text, now);
  text = rest.replace(/\s+/g, " ").trim();

  if (START_FIX.test(text)) {
    return at ? { type: "moveStart", at } : { type: "error", message: "Say the time too, like started at 7:30." };
  }
  if (END_FIX.test(text)) return at ? { type: "moveEnd", at } : { type: "off", at: null };

  // "done with the shop" is clocking out, so check that before the categories
  if (OFF.test(text)) return { type: "off", at };
  const r = resolveCat(text, cats, raw);
  return r.error ? { type: "error", message: r.error } : { type: "start", ...r, at };
}

// ── Punching ──

const catName = (data, id) => data.cats.find((c) => c.id === id)?.name || id;

function todayLine(data, now) {
  return `${hoursText(workedBetween(data.blocks, startOfDay(now), now, now))} today.`;
}

// The new category's id, adding it when it's new (notes gets a line saying so)
function catFor(data, cmd, notes) {
  if (!cmd.newCat) return cmd.cat;
  const id = cmd.newCat.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || newId();
  if (!data.cats.some((c) => c.id === id)) {
    data.cats.push({ id, name: cmd.newCat, words: [cmd.newCat.toLowerCase()] });
    notes.push(`Added ${cmd.newCat} as a new category.`);
  }
  return id;
}

// Voice changes only touch the last few blocks, so "undo" keeps a copy of just those
const UNDO_TAIL = 4;

// Applies what was said to data (changing it) and returns { ok, reply } to show or speak
export function punch(data, raw, now = new Date()) {
  const cmd = parse(raw, data.cats, now);
  if (cmd.type === "error") return { ok: false, reply: cmd.message };
  if (cmd.type === "status") return { ok: true, reply: status(data, now) };
  if (cmd.type === "undo") return undo(data, now);

  const from = Math.max(0, data.blocks.length - UNDO_TAIL);
  const before = { from, tail: JSON.parse(JSON.stringify(data.blocks.slice(from))) };
  const result = change(data, cmd, now);
  if (result.ok) data.undo = { ...before, what: result.reply.split(". ")[0].replace(/\.$/, "") };
  return result;
}

function status(data, now) {
  const open = data.blocks.find((b) => !b.end);
  if (!open) return `You’re clocked out. ${todayLine(data, now)}`;
  return `On ${catName(data, open.cat)} since ${clock(open.start)}, ${duration(now - Date.parse(open.start))}. ${todayLine(data, now)}`;
}

// Puts the last few blocks back the way they were before the last voice change
function undo(data, now) {
  const u = data.undo;
  if (!u) return { ok: false, reply: "There’s nothing to undo. Fix older punches on LMX Home." };
  data.blocks = data.blocks.slice(0, u.from).concat(u.tail);
  delete data.undo;
  return { ok: true, reply: `Undid: ${u.what}. ${status(data, now)}` };
}

function change(data, cmd, now) {
  const open = data.blocks.find((b) => !b.end);
  const last = data.blocks[data.blocks.length - 1];
  const notes = [];

  if (cmd.type === "recat") {
    const target = open || last;
    if (!target) return { ok: false, reply: "There’s no punch to change yet." };
    const cat = catFor(data, cmd, notes);
    if (target.cat === cat) return { ok: false, reply: `It’s already ${catName(data, cat)}.` };
    const was = catName(data, target.cat);
    target.cat = cat;
    const when = target.end ? `from ${clock(target.start)} to ${clock(target.end)}` : `since ${clock(target.start)}`;
    return { ok: true, reply: [`Changed ${was} ${when} to ${catName(data, cat)}.`, ...notes].join(" ") };
  }

  if (cmd.type === "moveStart") {
    const target = open || last;
    if (!target) return { ok: false, reply: "There’s no punch to change yet." };
    const at = cmd.at;
    const until = target.end ? Date.parse(target.end) : now.getTime();
    if (at.getTime() >= until - 60e3) return { ok: false, reply: `That’s not before the end of ${catName(data, target.cat)}. Say an earlier time.` };
    const i = data.blocks.indexOf(target);
    const prev = data.blocks[i - 1];
    if (prev && at.getTime() < Date.parse(prev.end) ) {
      if (at.getTime() - Date.parse(prev.start) < 60e3) {
        return { ok: false, reply: `That would cover your whole ${catName(data, prev.cat)} punch from ${clock(prev.start)}. Fix it on LMX Home.` };
      }
      prev.end = at.toISOString();
      notes.push(`${catName(data, prev.cat)} before it now ends at ${clock(at)}.`);
    }
    target.start = at.toISOString();
    delete target.check;
    return { ok: true, reply: [`${catName(data, target.cat)} now starts at ${clock(at)}.`, ...notes].join(" ") };
  }

  if (cmd.type === "moveEnd" && !open) {
    if (!last) return { ok: false, reply: "There’s no punch to change yet." };
    if (cmd.at.getTime() <= Date.parse(last.start) + 60e3) return { ok: false, reply: `That’s before ${catName(data, last.cat)} started at ${clock(last.start)}.` };
    last.end = cmd.at.toISOString();
    delete last.check;
    return { ok: true, reply: `${catName(data, last.cat)} now ends at ${clock(cmd.at)}, ${duration(cmd.at - Date.parse(last.start))}. ${todayLine(data, now)}` };
  }
  // "ended at 4:15" while something is running is clocking out at 4:15
  if (cmd.type === "moveEnd") cmd = { type: "off", at: cmd.at };

  const at = cmd.at || now;
  if (open && at < Date.parse(open.start)) {
    return { ok: false, reply: `That’s before ${catName(data, open.cat)} started at ${clock(open.start)}. To move that start, say started at and the time.` };
  }
  const close = () => {
    if (!open) return;
    open.end = at.toISOString();
    const ms = at - Date.parse(open.start);
    if (ms < 60e3) data.blocks.splice(data.blocks.indexOf(open), 1); // started by mistake: drop it
    else if (ms > LONG_MS) { open.check = true; notes.push(`Your ${catName(data, open.cat)} punch ran ${duration(ms)}, so check its end time on LMX Home.`); }
    return ms;
  };

  if (cmd.type === "off") {
    if (!open) return { ok: false, reply: `You weren’t clocked in. ${todayLine(data, now)}` };
    const ms = close();
    const what = ms < 60e3 ? `Cancelled ${catName(data, open.cat)}, it was under a minute.` : `Clocked out of ${catName(data, open.cat)} at ${clock(at)} after ${duration(ms)}.`;
    return { ok: true, reply: [what, ...notes, todayLine(data, now)].join(" ") };
  }

  const cat = catFor(data, cmd, notes);
  if (open && open.cat === cat && !cmd.at) {
    return { ok: false, reply: `Already on ${catName(data, cat)} since ${clock(open.start)}, ${duration(now - Date.parse(open.start))}.` };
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
  delete data.undo;
  b.start = start.toISOString();
  b.end = end ? end.toISOString() : null;
  b.cat = cat;
  delete b.check;
  data.blocks.sort((x, y) => x.start.localeCompare(y.start));
  return null;
}
