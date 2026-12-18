import { handle, httpError, requireAdmin } from "../server/http.js";
import { tillStaff, processReturn, staffActs } from "../server/till.js";
import { createRequest, actOnRequest } from "../server/approvals.js";
import { loadWaConfig, handshake, sendMessage, broadcast, markRead, signatureOk, handleWebhook, sendImage } from "../server/whatsapp.js";
import { adminDb } from "../server/firebase-admin.js";
import { storeBills, openBill } from "../server/bills.js";
import { checkSalePrices } from "../server/price-check.js";
import { normalizePhone } from "../js/whatsapp-docs.js";
import { processNightClose } from "../server/nightclose.js";

// One endpoint for till actions and WhatsApp. It stays a single function because the Hobby plan allows 12 per deployment.
//   POST /api/till                      till actions (return, approval-request, approval-act) and WhatsApp staff actions (send, broadcast, read)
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

const hasWhatsAppPage = async (staff) => { try { await staffActs(staff, "whatsapp", "add"); return true; } catch { return false; } };

// Without the WhatsApp page, an automatic message may only go where the business's own record says it goes:
// a receipt or return to the customer on that invoice, a purchase order to the supplier it was raised for,
// and a staff summary only to the staff numbers set in WhatsApp settings.
async function assertAutomaticRecipient(body) {
  const { cfg } = await loadWaConfig();
  const cc = cfg.defaultCountryCode || "880";
  const to = normalizePhone(String(body.to || ""), cc);
  const ref = String(body.data?.ref || "");
  const db = adminDb();
  if (body.recipient === "staff") {
    const numbers = String(cfg.staffPhones || "").split(/[,\n]/).map((x) => normalizePhone(x.trim(), cc)).filter(Boolean);
    if (to && numbers.includes(to)) return;
  } else if (body.recipient === "customers" && ref) {
    const sale = await db.collection("sales").where("invoiceNo", "==", ref).limit(1).get();
    const customerId = sale.empty ? "" : sale.docs[0].data().customerId;
    if (customerId) {
      const cust = await db.doc(`customers/${customerId}`).get();
      if (to && normalizePhone(cust.data()?.phone, cc) === to) return;
    }
  } else if (body.recipient === "suppliers" && ref) {
    const po = await db.collection("purchaseOrders").where("number", "==", ref).limit(1).get();
    const supplierId = po.empty ? "" : po.docs[0].data().supplierId;
    if (supplierId) {
      const sup = await db.doc(`suppliers/${supplierId}`).get();
      if (to && normalizePhone(sup.data()?.phone, cc) === to) return;
    }
  }
  throw httpError(403, "You cannot send WhatsApp messages to this number.");
}

// Staff may use the WhatsApp page. Staff on the till, purchasing, accounting or returns may only send the saved
// documents automatically from their own screens. Free text always needs the WhatsApp page.
async function assertWhatsApp(staff, body) {
  const automaticDocument = body.action === "send" && body.kind === "auto" && Boolean(body.docKey);
  if (automaticDocument) {
    for (const page of ["whatsapp", "pos", "purchasing", "accounting", "returns"]) {
      try { await staffActs(staff, page, "add"); return; } catch { /* try the next screen */ }
    }
    throw httpError(403, "You cannot send WhatsApp messages.");
  }
  await staffActs(staff, "whatsapp", "add");
}

const dispatch = handle(async (req) => {
  const action = req.body?.action;
  if (action === "test") {
    await requireAdmin(req, "admin-integrations");
    return handshake(`https://${req.headers.host}`);
  }
  const staff = await tillStaff(req);
  if (action === "return") return processReturn(staff, req.body);
  const canDo = (page, act) => staffActs(staff, page, act).then(() => true, () => false);
  if (action === "nightclose") return processNightClose(staff, req.body, canDo);
  if (action === "approval-request") return createRequest(staff, req.body, canDo);
  if (action === "approval-act") return actOnRequest(staff, req.body, canDo);
  if (action === "bill") return storeBills(staff, req.body);
  if (action === "bill-open") return openBill(staff, req.body);
  if (action === "quote") return checkSalePrices(staff, req.body);
  if (action === "image") {
    // A picture is sent automatically only as a receipt to the customer of its invoice; any other picture needs the WhatsApp page.
    if (req.body.kind === "auto") {
      await assertWhatsApp(staff, { action: "send", kind: "auto", docKey: "receipt" });
      if (!(await hasWhatsAppPage(staff))) await assertAutomaticRecipient({ to: req.body.to, recipient: "customers", data: { ref: req.body.invoiceNo } });
    } else {
      await staffActs(staff, "whatsapp", "add");
    }
    return sendImage({ to: req.body.to, dataUrl: req.body.dataUrl, caption: req.body.caption, kind: req.body.kind || "auto", by: staff.name, name: req.body.name });
  }
  if (WA_ACTIONS.includes(action)) {
    const body = req.body;
    await assertWhatsApp(staff, body);
    // Each button has its own saved permission. Automatic receipts are sent for the sale that was just made, so they follow the sale's checks.
    if (action === "send" && body.kind !== "auto") await staffActs(staff, "whatsapp", "sendMessage");
    if (action === "broadcast") await staffActs(staff, "whatsapp", "broadcast");
    if (action === "send" && body.kind === "auto" && !(await hasWhatsAppPage(staff))) await assertAutomaticRecipient(body);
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
