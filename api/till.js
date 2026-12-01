import { handle, httpError, requireAdmin } from "../server/http.js";
import { tillStaff, processReturn, approveDiscount, staffActs } from "../server/till.js";
import { loadWaConfig, handshake, sendMessage, broadcast, markRead, signatureOk, handleWebhook, sendImage } from "../server/whatsapp.js";

// One endpoint for till actions and WhatsApp. It stays a single function because the Hobby plan allows 12 per deployment.
//   POST /api/till                      till actions (return, discount-approval) and WhatsApp staff actions (send, broadcast, read)
//   POST /api/till  action "test"       administrator: connection and webhook check
//   GET  /api/till?whatsapp=hook        Meta verifies the webhook address
//   POST /api/till?whatsapp=hook        Meta delivers messages and delivery updates (signed with the app secret)
// The body is read raw, so the webhook signature is checked on the exact bytes Meta sent.
export const config = { api: { bodyParser: false } };

const WA_ACTIONS = ["send", "broadcast", "read"];

async function rawBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks);
}

// Staff may use the WhatsApp page; cashiers may send an automatic receipt after a sale.
async function assertWhatsApp(staff, body) {
  if (body.action === "send" && body.kind === "auto") {
    // Automatic messages come from whoever triggered them: the till, purchasing or returns.
    for (const page of ["whatsapp", "pos", "purchasing", "returns"]) {
      try { await staffActs(staff, page, "add"); return; } catch { /* try the next screen */ }
    }
    throw httpError(403, "You cannot send WhatsApp messages.");
  }
  await staffActs(staff, "whatsapp", "add");
}

const dispatch = handle(async (req) => {
  const action = req.body?.action;
  if (action === "test") {
    await requireAdmin(req);
    return handshake(`https://${req.headers.host}`);
  }
  const staff = await tillStaff(req);
  if (action === "return") return processReturn(staff, req.body);
  if (action === "discount-approval") return approveDiscount(staff, req.body);
  if (action === "image") {
    await assertWhatsApp(staff, { action: "send", kind: req.body.kind });
    return sendImage({ to: req.body.to, dataUrl: req.body.dataUrl, caption: req.body.caption, kind: req.body.kind || "auto", by: staff.name, name: req.body.name });
  }
  if (WA_ACTIONS.includes(action)) {
    const body = req.body;
    await assertWhatsApp(staff, body);
    if (action === "send") {
      return sendMessage({ to: body.to, text: body.text, docKey: body.docKey, data: body.data, recipient: body.recipient, kind: body.kind, by: staff.name, name: body.name });
    }
    if (action === "broadcast") {
      return broadcast({ recipients: body.recipients, docKey: body.docKey, text: body.text, data: body.data, by: staff.name });
    }
    return markRead(body.phone);
  }
  throw httpError(400, "Unknown till action.");
});

export default async function handler(req, res) {
  try {
    if (req.query?.whatsapp === "hook" && req.method === "GET") {
      const q = req.query;
      const { cfg } = await loadWaConfig();
      if (q["hub.mode"] === "subscribe" && cfg.verifyToken && q["hub.verify_token"] === cfg.verifyToken) {
        return res.status(200).send(String(q["hub.challenge"] || ""));
      }
      return res.status(403).send("Forbidden");
    }
    if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed." });

    const raw = await rawBody(req);

    if (req.query?.whatsapp === "hook") {
      const { appSecret } = await loadWaConfig();
      if (!signatureOk(raw, req.headers["x-hub-signature-256"], appSecret)) return res.status(401).end();
      await handleWebhook(JSON.parse(raw.toString("utf8") || "{}"));
      return res.status(200).end();
    }

    try { req.body = JSON.parse(raw.toString("utf8") || "{}"); } catch { req.body = {}; }
    return dispatch(req, res);
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: "Something went wrong. Please try again." });
  }
}
