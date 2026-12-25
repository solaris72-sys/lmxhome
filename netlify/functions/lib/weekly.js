import crypto from "node:crypto";
import { upcomingEvents, sortKey } from "./calendar.js";
import { getStore } from "@netlify/blobs";
import { getSnapshot } from "./store.js";
import { loadHours, workedBetween } from "./hours.js";
import { loadMarketing } from "./marketing.js";

// The Sunday evening email: a look back at the week (wins, hours, money, inquiries) and a look ahead
// (top priorities, taxes and filings, applications, the calendar, the next steps under each goal,
// and Claude's open questions). Taylor can reply to it with plans and new priorities; the reply goes
// through the same steps as "Tell Claude" on the page (see email-reply.js).
const WEEK_DAYS = 7;
const TAX_DAYS = 30;
const OPP_DAYS = 14;
const QUESTIONS_SHOWN = 3;
const STEPS_PER_GOAL = 2;
const SITE = "https://lmxhome.netlify.app";
const TAXY = /\b(tax|taxes|cdtfa|irs|ftb|franchise tax|1040|540|1120|sales tax)\b/i;

const C = { ink: "#3D2009", muted: "#7B4F2E", accent: "#A0673A", red: "#A3321F", green: "#3F6B35" };

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
}

const laDate = (d) => d.toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });
const dayOf = (e) => e.start.date || laDate(new Date(e.start.at));
const longDay = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" });
const timeOf = (e) => (e.allDay ? "" : new Date(e.start.at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/Los_Angeles" }).replace(":00", ""));
const addDays = (iso, n) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const dollars = (n) => "$" + Math.round(n || 0).toLocaleString("en-US");
const hours = (ms) => `${Math.round(ms / 36e4) / 10} h`;
const plain = (s) => String(s || "").replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, "$1").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/\*\*/g, "");

function daysAway(today, iso) {
  const n = Math.round((Date.parse(`${iso}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 864e5);
  return n === 0 ? "today" : n === 1 ? "tomorrow" : `in ${n} days`;
}

const row = (html, text) => ({ html, text });
const muted = (s) => `<span style="color:${C.muted}">${escapeHtml(s)}</span>`;

function section(title, rows, note = "") {
  if (!rows.length && !note) return { html: "", text: "" };
  return {
    html: `<h3 style="font-weight:normal;color:${C.ink};margin:26px 0 8px;font-size:19px">${escapeHtml(title)}</h3>` +
      rows.map((r) => `<div style="margin:0 0 8px;color:${C.ink};font-size:15px">${r.html}</div>`).join("") +
      (note ? `<div style="margin:0 0 8px;color:${C.muted};font-size:13px">${escapeHtml(note)}</div>` : ""),
    text: [title.toUpperCase(), ...rows.map((r) => `- ${r.text}`), note, ""].filter((l) => l !== "").join("\n") + "\n",
  };
}

// ── Replies ──
// Replies go to a private address on the sending domain (weekly-<token>@...), which Resend receives
// and posts to /api/email-reply. Turned on once RESEND_WEBHOOK_SECRET is set in Netlify.
export const repliesOn = () => Boolean(process.env.RESEND_WEBHOOK_SECRET && process.env.FROM_EMAIL && process.env.SESSION_SECRET);
const replyToken = () => crypto.createHmac("sha256", process.env.SESSION_SECRET || "").update("weekly-reply").digest("hex").slice(0, 16);
export const bareAddress = (s) => (/<([^>]+)>/.exec(String(s || ""))?.[1] || String(s || "")).trim().toLowerCase();
export function replyAddress() {
  const domain = bareAddress(process.env.FROM_EMAIL).split("@")[1];
  return `LMX Home <weekly-${replyToken()}@${domain}>`;
}
export const isReplyAddress = (addr) => bareAddress(addr) === bareAddress(replyAddress());

// ── The look back ──

function lastWeekWins(snapshot, now) {
  const since = now.getTime() - WEEK_DAYS * 864e5;
  return (snapshot?.accomplishments || [])
    .filter((d) => Date.parse(`${d.date} 23:59`) >= since)
    .flatMap((d) => d.items)
    .map((i) => row(`✓ ${escapeHtml(i)}`, i));
}

async function hoursRows(now) {
  const data = await loadHours().catch(() => null);
  if (!data?.blocks?.length) return { rows: [], note: "No hours logged yet. Say \"Hey Siri, clock in\" to start." };
  const weekAgo = new Date(now.getTime() - WEEK_DAYS * 864e5);
  const twoAgo = new Date(now.getTime() - 2 * WEEK_DAYS * 864e5);
  const byCat = data.cats
    .map((c) => {
      const blocks = data.blocks.filter((b) => b.cat === c.id);
      return { name: c.name, week: workedBetween(blocks, weekAgo, now, now), before: workedBetween(blocks, twoAgo, weekAgo, now) };
    })
    .filter((c) => c.week || c.before);
  const total = byCat.reduce((n, c) => n + c.week, 0);
  const before = byCat.reduce((n, c) => n + c.before, 0);
  if (!total && !before) return { rows: [], note: "No hours logged in the last two weeks." };
  const rows = [row(`<strong>${hours(total)}</strong> in the last 7 days ${muted(`(${hours(before)} the week before)`)}`, `${hours(total)} in the last 7 days (${hours(before)} the week before)`)];
  const parts = byCat.filter((c) => c.week).map((c) => `${c.name} ${hours(c.week)}`).join(" · ");
  if (parts) rows.push(row(muted(parts), parts));
  return { rows, note: "" };
}

function moneyRows(snapshot, today) {
  const m = snapshot?.money;
  if (!m?.income) return [];
  const need = (m.personal?.total || 0) + (m.business?.total || 0);
  const month = today.slice(0, 7);
  const prev = addDays(`${month}-01`, -1).slice(0, 7);
  const monthName = (k) => new Date(`${k}-15T12:00:00Z`).toLocaleDateString("en-US", { month: "long", timeZone: "UTC" });
  const byMonth = m.income.byMonth || {};
  const rows = [];
  const line = (k) => {
    const got = byMonth[k] || 0;
    const gap = need ? (got >= need ? ` <span style="color:${C.green}">covers the ${dollars(need)} you need</span>` : ` ${muted(`of the ${dollars(need)} you need`)}`) : "";
    return row(`${monthName(k)}: <strong>${dollars(got)}</strong>${gap}`, `${monthName(k)}: ${dollars(got)}${need ? ` of the ${dollars(need)} you need` : ""}`);
  };
  rows.push(line(month), line(prev));
  if (m.income.year && Number(today.slice(0, 4)) === m.income.year) {
    const months = Number(today.slice(5, 7));
    rows.push(row(`So far this year: <strong>${dollars(m.income.total)}</strong> ${muted(`(about ${dollars(m.income.total / months)} a month)`)}`, `So far this year: ${dollars(m.income.total)} (about ${dollars(m.income.total / months)} a month)`));
  }
  const open = (m.income.open || []).map((j) => `${j.name}${j.paid ? ` (${dollars(j.paid)} paid)` : ""}`);
  if (open.length) rows.push(row(`In progress: ${escapeHtml(open.join(", "))}`, `In progress: ${open.join(", ")}`));
  return rows;
}

async function marketingRows(now) {
  const data = await loadMarketing().catch(() => null);
  if (!data) return { rows: [], note: "" };
  const weekAgo = now.getTime() - WEEK_DAYS * 864e5;
  const monthStart = `${laDate(now).slice(0, 7)}-01`;
  const week = data.inquiries.filter((i) => Date.parse(i.at) >= weekAgo);
  const month = data.inquiries.filter((i) => laDate(new Date(i.at)) >= monthStart);
  const rows = [];
  if (week.length) {
    const count = {};
    for (const i of week) count[i.source || "unknown"] = (count[i.source || "unknown"] || 0) + 1;
    const by = Object.entries(count).sort((a, b) => b[1] - a[1]).map(([s, n]) => `${s} ${n}`).join(", ");
    rows.push(row(`<strong>${week.length}</strong> inquir${week.length === 1 ? "y" : "ies"} this week ${muted(`(${by})`)}`, `${week.length} inquiries this week (${by})`));
    for (const i of week.slice(-3)) if (i.about) rows.push(row(muted(`${i.channel || ""} from ${i.source}: ${i.about}`), `${i.channel || ""} from ${i.source}: ${i.about}`));
  }
  rows.push(row(`${month.length} this month ${muted(`· ${data.inquiries.length} logged in all`)}`, `${month.length} this month, ${data.inquiries.length} logged in all`));
  const note = week.length ? "" : "None logged this week. When someone calls or texts, say \"Hey Siri, new inquiry\" and where they found you.";
  return { rows, note };
}

// ── The look ahead ──

function goalSteps(rm) {
  const byGoal = new Map();
  for (const g of rm?.groups || []) {
    if (g.area || /^(Before Next Session|Archive)/i.test(g.section || "") || /parked/i.test(g.goal || "")) continue;
    const list = byGoal.get(g.goal) || [];
    for (const t of g.tasks) if (!t.done) list.push(t.text);
    byGoal.set(g.goal, list);
  }
  return [...byGoal]
    .filter(([, tasks]) => tasks.length)
    .map(([goal, tasks]) => row(
      `<strong>${escapeHtml(goal)}</strong> ${muted(`(${tasks.length} open)`)}<br>` + tasks.slice(0, STEPS_PER_GOAL).map((t) => `☐ ${escapeHtml(plain(t))}`).join("<br>"),
      `${goal} (${tasks.length} open): ${tasks.slice(0, STEPS_PER_GOAL).map(plain).join("; ")}`,
    ));
}

export async function buildWeekly(now = new Date()) {
  const today = laDate(now);
  const weekEnd = addDays(today, WEEK_DAYS - 1);
  const [cal, snapshot, hrs, mk] = await Promise.all([upcomingEvents(TAX_DAYS), getSnapshot(), hoursRows(now), marketingRows(now)]);
  const ahead = cal.events.filter((e) => dayOf(e) >= today);
  const roadmaps = snapshot?.roadmaps || [];
  const rm = roadmaps.find((r) => r.direction);

  // Taxes and filings a month out, so there's time to get the numbers together
  const taxes = ahead.filter((e) => e.calendar !== "Opportunities" && TAXY.test(e.title));
  const taxRows = taxes.map((e) => row(
    `<strong>${escapeHtml(e.title)}</strong> <span style="color:${C.red}">${escapeHtml(longDay(dayOf(e)))}, ${daysAway(today, dayOf(e))}</span>`,
    `${e.title}: ${longDay(dayOf(e))}, ${daysAway(today, dayOf(e))}`,
  ));

  // Applications opening or closing in the next two weeks
  const opps = ahead.filter((e) => e.calendar === "Opportunities" && dayOf(e) <= addDays(today, OPP_DAYS - 1));
  const oppRows = opps.map((e) => row(
    `<a href="${escapeHtml(e.url || "https://lmxopportunities.netlify.app")}" style="color:${C.ink}">${escapeHtml(e.title)}</a>` +
      ` <span style="color:${e.kind === "deadline" ? C.red : C.accent}">${escapeHtml(longDay(dayOf(e)))}, ${daysAway(today, dayOf(e))}</span>` +
      (e.tab ? ` <span style="color:${C.muted};font-size:13px">${escapeHtml(e.tab)}</span>` : ""),
    `${e.title}: ${longDay(dayOf(e))}, ${daysAway(today, dayOf(e))}${e.url ? ` ${e.url}` : ""}`,
  ));

  // Everything else on the calendar this week, by day
  const shown = new Set([...taxes, ...opps]);
  const week = ahead.filter((e) => !shown.has(e) && dayOf(e) <= weekEnd).sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
  const weekRows = week.map((e) => {
    const when = `${longDay(dayOf(e))}${timeOf(e) ? `, ${timeOf(e)}` : ""}`;
    return row(
      `${muted(when)} ${escapeHtml(e.title)}${e.location ? ` ${muted(`· ${e.location}`)}` : ""}`,
      `${when}: ${e.title}${e.location ? ` (${e.location})` : ""}`,
    );
  });

  // Top priorities from each road map
  const steps = roadmaps.flatMap((r) => r.groups.filter((g) => /^(top priorities|next steps)$/i.test(g.heading)).flatMap((g) => g.tasks.filter((t) => !t.done).map((t) => ({ r, t }))));
  const stepRows = steps.map(({ r, t }) => row(
    `☐ ${escapeHtml(plain(t.text))}${roadmaps.length > 1 ? ` <span style="color:${C.muted};font-size:13px">${escapeHtml(r.name)}</span>` : ""}`,
    plain(t.text),
  ));

  // Claude's newest open questions, numbered so a reply can say "Q2: ..."
  const open = roadmaps.flatMap((r) => (r.questions || []).filter((q) => !q.answers?.length));
  const newest = open.slice(-QUESTIONS_SHOWN).reverse();
  const qRows = newest.map((q, i) => row(`<strong>Q${i + 1}</strong> ${escapeHtml(plain(q.text))}`, `Q${i + 1}: ${plain(q.text)}`));
  const qNote = open.length > newest.length ? `${open.length - newest.length} more on LMX Home.` : "";

  const focus = rm?.direction?.focus ? plain(rm.direction.focus) : "";
  const wins = lastWeekWins(snapshot, now);
  const money = moneyRows(snapshot, today);
  const replies = repliesOn();

  const parts = [
    section("Top priorities", stepRows),
    section(`Taxes and filings (next ${TAX_DAYS} days)`, taxRows),
    section("Applications opening or closing", oppRows),
    section("This week on the calendar", weekRows),
    section("Last week", wins, wins.length ? "" : "No wins logged this week. Reply with what you got done and they'll be added."),
    section("Hours", hrs.rows, hrs.note),
    section("Money", money),
    section("Inquiries", mk.rows, mk.note),
    section("Next steps by goal", goalSteps(rm)),
    section("Questions from Claude", qRows, qNote),
  ];
  const problems = cal.errors.length ? `<p style="color:${C.red};font-size:13px">Couldn't read part of the calendar: ${escapeHtml(cal.errors.join(" "))}</p>` : "";
  const notSetUp = cal.configured ? "" : `<p style="color:${C.muted};font-size:13px">Your Google Calendar isn't connected to LMX Home yet, so only Opportunities dates are here.</p>`;
  const replyHow = "Reply to this email with what you have planned this week, new priorities, what got done, or answers (\"Q1: ...\"). Claude updates your Road Map and writes back with what changed.";
  const replyBox = replies
    ? `<div style="margin:18px 0 0;padding:12px 14px;background:#F6EEE4;border-left:3px solid ${C.accent};font-size:15px;color:${C.ink}">${escapeHtml(replyHow)}</div>`
    : "";

  const first = taxes[0] || opps.find((e) => e.kind === "deadline");
  const subject = `Your week ahead (${longDay(addDays(today, 1)).replace(/^\w+, /, "")})` + (first ? `: ${first.title} ${daysAway(today, dayOf(first))}` : "");
  const html =
    `<div style="font-family:Georgia,serif;max-width:640px;color:${C.ink}">` +
    `<h2 style="font-weight:normal;color:${C.ink};margin:0 0 4px">The week ahead</h2>` +
    `<p style="color:${C.muted};margin:0">${escapeHtml(longDay(addDays(today, 1)))} to ${escapeHtml(longDay(addDays(today, WEEK_DAYS)))}</p>` +
    (focus ? `<p style="color:${C.ink};margin:14px 0 0;font-size:15px"><strong>Main focus:</strong> ${escapeHtml(focus)}</p>` : "") +
    replyBox + notSetUp + problems +
    parts.map((p) => p.html).join("") +
    (replies ? `<p style="margin-top:28px;color:${C.muted};font-size:14px">Just hit reply. A few lines is plenty.</p>` : "") +
    `<p style="margin-top:18px"><a href="${SITE}" style="color:${C.accent}">Open LMX Home</a></p></div>`;
  const text = [subject, "", focus ? `Main focus: ${focus}\n` : "", replies ? `${replyHow}\n` : "", ...parts.map((p) => p.text).filter(Boolean), SITE].join("\n");
  return { subject, html, text, questions: newest.map((q) => plain(q.text)) };
}

// Sends through Resend. extra: { subject, html, text, headers } to send something else (the reply to a reply)
export async function sendEmail({ subject, html, text, headers }) {
  const { RESEND_API_KEY, FROM_EMAIL, DIGEST_EMAIL } = process.env;
  if (!RESEND_API_KEY || !FROM_EMAIL || !DIGEST_EMAIL) {
    return { sent: false, reason: "Email isn't set up on LMX Home yet (RESEND_API_KEY, FROM_EMAIL or DIGEST_EMAIL missing in Netlify)" };
  }
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${RESEND_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({ from: FROM_EMAIL, to: DIGEST_EMAIL, subject, html, text, ...(repliesOn() ? { reply_to: replyAddress() } : {}), ...(headers ? { headers } : {}) }),
  });
  if (!res.ok) return { sent: false, reason: `Resend error ${res.status}: ${await res.text()}` };
  return { sent: true, reason: subject };
}

export async function sendWeekly() {
  if (!process.env.RESEND_API_KEY) return sendEmail({});
  const weekly = await buildWeekly();
  const result = await sendEmail(weekly);
  // So a reply that says "Q2: ..." can be matched to the question that was Q2 in this email
  if (result.sent) await getStore({ name: "home", consistency: "strong" }).setJSON("weekly-sent.json", { at: new Date().toISOString(), questions: weekly.questions });
  return result;
}

export const lastSent = async () => (await getStore({ name: "home", consistency: "strong" }).get("weekly-sent.json", { type: "json" })) || null;
