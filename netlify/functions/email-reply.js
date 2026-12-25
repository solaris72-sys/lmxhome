import { json } from "./lib/http.js";
import { verifyWebhook, internalToken, firstTime, logReply } from "./lib/emailreply.js";
import { bareAddress, isReplyAddress } from "./lib/weekly.js";

// POST /api/email-reply: Resend's "email.received" webhook. Checks it's signed by Resend, sent to the
// weekly email's private reply address, and from Taylor's address, then hands it to
// email-reply-background (Claude can take a minute; webhooks want a quick answer).
export default async (req) => {
  if (req.method !== "POST") return new Response("POST only", { status: 405 });
  const body = await req.text();
  if (!verifyWebhook(body, req.headers, process.env.RESEND_WEBHOOK_SECRET)) return new Response("Bad signature", { status: 401 });
  let event;
  try {
    event = JSON.parse(body);
  } catch {
    return new Response("Not JSON", { status: 400 });
  }
  if (event.type !== "email.received") return json({ ok: true, ignored: event.type });
  const d = event.data || {};
  if (![...(d.to || []), ...(d.received_for || [])].some(isReplyAddress)) {
    await logReply({ result: "ignored: not sent to the reply address" });
    return json({ ok: true, ignored: "not the reply address" });
  }
  if (bareAddress(d.from) !== bareAddress(process.env.DIGEST_EMAIL)) {
    await logReply({ result: "ignored: not from Taylor's address" });
    return json({ ok: true, ignored: "not from Taylor" });
  }
  if (!d.email_id || !(await firstTime(d.email_id))) return json({ ok: true, ignored: "already handled" });
  await fetch(new URL("/.netlify/functions/email-reply-background", req.url), {
    method: "POST",
    headers: { "x-internal": internalToken(), "content-type": "application/json" },
    body: JSON.stringify({ emailId: d.email_id }),
  });
  return json({ ok: true });
};
