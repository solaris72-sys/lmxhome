import { isAuthenticated } from "./lib/auth.js";
import { setJob } from "./lib/store.js";
import { tellClaude } from "./lib/tellclaude.js";

// Background function: Claude can take a minute. The page sends what Taylor typed ("Tell Claude")
// and polls update-result. The work itself is in lib/tellclaude.js (shared with email replies).
export default async (req) => {
  if (!isAuthenticated(req)) return;
  let body;
  try {
    body = await req.json();
  } catch {
    return;
  }
  const jobId = String(body?.jobId || "").replace(/[^a-z0-9]/gi, "").slice(0, 40);
  const update = String(body?.text || "").replace(/\r\n?/g, "\n").trim().slice(0, 6000);
  if (!jobId || !update) return;
  try {
    await setJob(jobId, { done: true, ...(await tellClaude(update, { source: "page" })) });
  } catch (err) {
    await setJob(jobId, { done: true, error: err.message || String(err) });
  }
};
