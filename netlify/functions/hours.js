import { requireAuth } from "./lib/auth.js";
import { loadHours, saveHours, newKey, punch, editBlock } from "./lib/hours.js";
import { json } from "./lib/http.js";

// The Hours card (logged in):
// GET: categories, blocks and the Siri link key
// POST { text } punches like Siri does (the card's buttons) · POST { action: "newKey" } makes a new Siri link
// PATCH { id, start, end, cat } fixes a block · DELETE { id } removes one
export default async (req) => {
  const unauthorized = requireAuth(req);
  if (unauthorized) return unauthorized;
  const data = await loadHours();
  const view = (extra) => json({ cats: data.cats, blocks: data.blocks, key: data.key, ...extra }); // not the undo copy
  if (req.method === "GET") return view();

  let body;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid request" }, 400);
  }

  if (req.method === "POST" && body.action === "newKey") {
    data.key = newKey();
    await saveHours(data);
    return view();
  }
  if (req.method === "POST") {
    const result = punch(data, String(body.text || "").slice(0, 200));
    if (!result.ok) return json({ error: result.reply }, 400);
    await saveHours(data);
    return view({ reply: result.reply });
  }
  if (req.method === "PATCH") {
    const problem = editBlock(data, String(body.id || ""), { start: body.start, end: body.end, cat: body.cat });
    if (problem) return json({ error: problem }, 400);
    await saveHours(data);
    return view();
  }
  if (req.method === "DELETE") {
    const i = data.blocks.findIndex((b) => b.id === body.id);
    if (i === -1) return json({ error: "That block is gone. Refresh the page." }, 400);
    data.blocks.splice(i, 1);
    delete data.undo; // the voice undo copy no longer matches
    await saveHours(data);
    return view();
  }
  return new Response("Method not allowed", { status: 405 });
};
