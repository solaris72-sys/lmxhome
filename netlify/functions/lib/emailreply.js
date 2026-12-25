import crypto from "node:crypto";
import { getStore } from "@netlify/blobs";

// Shared by email-reply.js (Resend's webhook) and email-reply-background.js (the slow part)

const store = () => getStore({ name: "home", consistency: "strong" });
const LOG_KEY = "email-reply-log.json";

// Resend signs webhooks the Svix way: HMAC-SHA256 of "id.timestamp.body" with the base64 secret after "whsec_"
export function verifyWebhook(body, headers, secret) {
  const id = headers.get("svix-id");
  const ts = headers.get("svix-timestamp");
  const sigs = headers.get("svix-signature");
  if (!secret || !id || !ts || !sigs) return false;
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 5 * 60) return false;
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const expected = crypto.createHmac("sha256", key).update(`${id}.${ts}.${body}`).digest();
  return sigs.split(" ").some((s) => {
    const [version, value] = s.split(",");
    if (version !== "v1" || !value) return false;
    const given = Buffer.from(value, "base64");
    return given.length === expected.length && crypto.timingSafeEqual(given, expected);
  });
}

// The background function only takes calls from the webhook function
export const internalToken = () => crypto.createHmac("sha256", process.env.SESSION_SECRET || "").update("email-reply-internal").digest("hex");
export function internalOk(req) {
  const given = Buffer.from(req.headers.get("x-internal") || "");
  const want = Buffer.from(internalToken());
  return Boolean(process.env.SESSION_SECRET) && given.length === want.length && crypto.timingSafeEqual(given, want);
}

// Each email handled once, even if Resend retries
export async function firstTime(emailId) {
  const key = `email-reply-${String(emailId).replace(/[^a-z0-9-]/gi, "").slice(0, 60)}`;
  if (await store().get(key)) return false;
  await store().set(key, new Date().toISOString());
  return true;
}

// The last 15 replies and what happened, for troubleshooting (never the email text itself)
export async function logReply(entry) {
  const log = (await store().get(LOG_KEY, { type: "json" })) || [];
  log.push({ at: new Date().toISOString(), ...entry });
  await store().setJSON(LOG_KEY, log.slice(-15));
}

// Proton, Gmail and Apple Mail all quote the original under an "On <date>, <name> wrote:" line
export function replyText(email) {
  let text = email.text || htmlToText(email.html || "");
  text = text.replace(/\r\n?/g, "\n");
  const cuts = [
    /^\s*On .{0,200}?wrote:\s*$/ims,
    /^-{2,}\s*Original Message\s*-{2,}/im,
    /^-{2,}\s*Forwarded message\s*-{2,}/im,
    /^\s*From: .+\n\s*(Sent|Date): /im,
    /^\s*Sent with Proton Mail/im,
    /^\s*Sent from my (iPhone|iPad)/im,
  ];
  for (const re of cuts) {
    const m = re.exec(text);
    if (m) text = text.slice(0, m.index);
  }
  return text.split("\n").filter((l) => !/^\s*>/.test(l)).join("\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, 6000);
}

function htmlToText(html) {
  return html
    .replace(/<blockquote[\s\S]*?<\/blockquote>/gi, "")
    .replace(/<(br|\/p|\/div|\/li|\/h\d)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
}

// DKIM or DMARC must pass, so a forged "From" can't change the Road Map
export function authenticated(email) {
  const a = email.authentication;
  if (!a) return false;
  const passed = (v) => /\bpass\b/i.test(typeof v === "string" ? v : JSON.stringify(v ?? ""));
  return passed(a.dkim) || passed(a.dmarc);
}

export async function fetchReceived(emailId) {
  const res = await fetch(`https://api.resend.com/emails/receiving/${encodeURIComponent(emailId)}`, {
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}` },
  });
  if (!res.ok) throw new Error(`Resend ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.json();
}
