import { internalOk, fetchReceived, replyText, authenticated, logReply } from "./lib/emailreply.js";
import { bareAddress, sendEmail, lastSent } from "./lib/weekly.js";
import { tellClaude } from "./lib/tellclaude.js";

// Background function: reads Taylor's reply to the weekly email, runs it through "Tell Claude", and
// emails back what changed (in the same thread).
const SITE = "https://lmxhome.netlify.app";
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

function answerEmail(original, title, paragraphs, items = []) {
  const subject = /^re:/i.test(original.subject || "") ? original.subject : `Re: ${original.subject || "Your week ahead"}`;
  const html =
    `<div style="font-family:Georgia,serif;max-width:640px;color:#3D2009;font-size:15px">` +
    `<h3 style="font-weight:normal;margin:0 0 10px;font-size:19px">${esc(title)}</h3>` +
    paragraphs.map((p) => `<p style="margin:0 0 12px">${esc(p)}</p>`).join("") +
    (items.length ? `<ul style="margin:0 0 12px;padding-left:20px">${items.map((i) => `<li style="margin:0 0 6px">${esc(i)}</li>`).join("")}</ul>` : "") +
    `<p style="color:#7B4F2E;font-size:13px">These show on <a href="${SITE}" style="color:#A0673A">LMX Home</a> now and reach Obsidian the next time your computer syncs. Reply again to change anything.</p></div>`;
  const text = [title, "", ...paragraphs, "", ...items.map((i) => `- ${i}`), "", `These show on LMX Home now (${SITE}) and reach Obsidian the next time your computer syncs.`].join("\n");
  const headers = original.message_id ? { "In-Reply-To": original.message_id, References: original.message_id } : undefined;
  return { subject, html, text, headers };
}

export default async (req) => {
  if (!internalOk(req)) return;
  let emailId;
  try {
    emailId = (await req.json()).emailId;
  } catch {
    return;
  }
  let email = {};
  try {
    email = await fetchReceived(emailId);
    if (bareAddress(email.from) !== bareAddress(process.env.DIGEST_EMAIL)) {
      await logReply({ emailId, result: "ignored: not from Taylor's address" });
      return;
    }
    if (!authenticated(email)) {
      await logReply({ emailId, result: "ignored: DKIM and DMARC didn't pass", authentication: email.authentication ?? null });
      return;
    }
    const update = replyText(email);
    if (!update) {
      await sendEmail(answerEmail(email, "Your reply came through empty", ["I couldn't find any words above the quoted email. Write your plans or priorities at the top and send it again."]));
      await logReply({ emailId, result: "empty" });
      return;
    }
    const sent = await lastSent();
    const numbered = (sent?.questions || []).map((q, i) => `Q${i + 1} in the email was: ${q}`).join("\n");
    const result = await tellClaude(numbered && /\bQ\d\b/i.test(update) ? `${update}\n\n(${numbered})` : update, { source: "email" });
    const items = [...result.accomplishments.map((a) => `Accomplished: ${a}`), ...result.changes];
    const paragraphs = [result.reply];
    if (result.skipped.length) paragraphs.push(`I couldn't match ${result.skipped.length} change${result.skipped.length > 1 ? "s" : ""} to your Road Map, so I left ${result.skipped.length > 1 ? "them" : "it"} out: ${result.skipped.join("; ")}.`);
    await sendEmail(answerEmail(email, items.length ? "Got it. Here's what I changed" : "Got it", paragraphs, items));
    await logReply({ emailId, result: "done", changes: items.length, skipped: result.skipped.length });
  } catch (err) {
    await logReply({ emailId, result: `error: ${err.message || err}` });
    try {
      await sendEmail(answerEmail(email, "I couldn't process your reply", [`Something went wrong: ${err.message || err}`, "Nothing was changed. You can paste the same text into Tell Claude on LMX Home instead."]));
    } catch {}
  }
};
