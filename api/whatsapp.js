import { httpError, requireAdmin, HttpError } from "../server/http.js";
import { tillStaff, staffActs } from "../server/till.js";
import { loadWaConfig, handshake, sendMessage, broadcast, markRead, signatureOk, handleWebhook } from "../server/whatsapp.js";

// One function for WhatsApp, to stay within the hosting plan's function limit:
//   GET  /api/whatsapp?hook=1  Meta asks to verify the webhook address.
//   POST /api/whatsapp?hook=1  Meta delivers incoming messages and delivery updates (signed with the app secret).
//   POST /api/whatsapp         staff actions: send, broadcast, read, and admin test.
// The request body is read raw, because the webhook signature is checked on the exact bytes Meta sent.
export const config = { api: { bodyParser: false } };

async function rawBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks);
}

// Staff may use the WhatsApp page; cashiers may send an automatic receipt after a sale.
async function assertWhatsApp(staff, body) {
  if (body.action === "send" && body.kind === "auto") {
    try { await staffActs(staff, "whatsapp", "add"); return; } catch { await staffActs(staff, "pos", "add"); return; }
  }
  await staffActs(staff, "whatsapp", "add");
}

export default async function handler(req, res) {
  try {
    if (req.query?.hook !== undefined && req.method === "GET") {
      const q = req.query;
      const { cfg } = await loadWaConfig();
      if (q["hub.mode"] === "subscribe" && cfg.verifyToken && q["hub.verify_token"] === cfg.verifyToken) {
        return res.status(200).send(String(q["hub.challenge"] || ""));
      }
      return res.status(403).send("Forbidden");
    }
    if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed." });

    const raw = await rawBody(req);

    if (req.query?.hook !== undefined) {
      const { appSecret } = await loadWaConfig();
      if (!signatureOk(raw, req.headers["x-hub-signature-256"], appSecret)) return res.status(401).end();
      await handleWebhook(JSON.parse(raw.toString("utf8") || "{}"));
      return res.status(200).end();
    }

    let body;
    try { body = JSON.parse(raw.toString("utf8") || "{}"); } catch { throw httpError(400, "The request could not be read."); }

    if (body.action === "test") {
      await requireAdmin(req);
      return res.status(200).json(await handshake(`https://${req.headers.host}`));
    }
    const staff = await tillStaff(req);
    await assertWhatsApp(staff, body);
    if (body.action === "send") {
      return res.status(200).json(await sendMessage({
        to: body.to, text: body.text, docKey: body.docKey, data: body.data, recipient: body.recipient, kind: body.kind, by: staff.name, name: body.name,
      }));
    }
    if (body.action === "broadcast") {
      return res.status(200).json(await broadcast({ recipients: body.recipients, docKey: body.docKey, text: body.text, data: body.data, by: staff.name }));
    }
    if (body.action === "read") {
      return res.status(200).json(await markRead(body.phone));
    }
    throw httpError(400, "Unknown WhatsApp action.");
  } catch (err) {
    if (err instanceof HttpError || err.expose) return res.status(err.status || 500).json({ error: err.message });
    console.error(err);
    return res.status(500).json({ error: "Something went wrong. Please try again." });
  }
}
