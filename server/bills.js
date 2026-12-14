// Supplier invoices, expense bills and voucher attachments. The file itself is kept in the shop's private Google Drive
// folder through the Sheets script, which also adds a row to the Bills tab. Firestore keeps only the link, name and size,
// so a bill can be opened, downloaded or printed from the purchase, expense or voucher it belongs to.
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "./firebase-admin.js";
import { httpError } from "./errors.js";
import { staffActs } from "./till.js";

const MAX_FILES = 8;
const MAX_FILE_BYTES = 2.5 * 1024 * 1024;   // raw size of one file
const MAX_TOTAL_BYTES = 2.8 * 1024 * 1024;  // raw size of one upload (the request body limit is about 4.5 MB once encoded)
const DRIVE_ID = /^[A-Za-z0-9_-]{10,}$/;

async function sheetsConfig() {
  const c = (await adminDb().doc("settings/integrations").get()).data() || {};
  if (!c.sheetsUrl) throw httpError(409, "Google Sheets is not connected yet. Ask an administrator to set it up in Administration → Integrations.");
  return { url: c.sheetsUrl, secret: c.sheetsSecret || "" };
}

async function callScript(cfg, payload) {
  const res = await fetch(cfg.url, {
    method: "POST",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify({ secret: cfg.secret, ...payload }),
    signal: AbortSignal.timeout?.(45000),
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { throw httpError(502, "Unexpected reply from the Sheets script. Check its deployment access setting."); }
  if (!json.ok) throw httpError(502, json.error || "The Sheets script refused the file.");
  return json;
}

const DATA_URL = /^data:([^;,]*)(?:;[^,]*)?;base64,([A-Za-z0-9+/=]+)$/;

function checkFiles(bills) {
  if (!Array.isArray(bills) || !bills.length) throw httpError(400, "Attach at least one file.");
  if (bills.length > MAX_FILES) throw httpError(400, `Attach up to ${MAX_FILES} files at a time.`);
  let total = 0;
  return bills.map((b) => {
    const m = DATA_URL.exec(String(b?.data || ""));
    if (!m) throw httpError(400, "A file could not be read. Attach it again.");
    const size = Buffer.byteLength(m[2], "base64");
    if (!size) throw httpError(400, "A file is empty.");
    if (size > MAX_FILE_BYTES) throw httpError(400, `${String(b.name || "A file")} is larger than 2.5 MB. Save a smaller copy.`);
    total += size;
    if (total > MAX_TOTAL_BYTES) throw httpError(400, "These files are too large together. Attach fewer pages at a time.");
    const name = String(b.name || "bill").replace(/[\\/:*?"<>|]/g, "-").slice(0, 120) || "bill";
    return { name, type: m[1] || "application/octet-stream", size, data: `data:${m[1] || "application/octet-stream"};base64,${m[2]}` };
  });
}

/** Works out the document a bill belongs to, who may attach to it, and the details written to the Bills tab. */
async function documentFor(staff, refKind, refId) {
  const db = adminDb();
  if (refKind === "purchase") {
    if (!(await staffActs(staff, "purchasing", "add").then(() => true, () => false)) && !(await staffActs(staff, "accounting", "add").then(() => true, () => false))) {
      throw httpError(403, "Your role does not allow this.");
    }
    const ref = db.doc(`purchases/${refId}`);
    const d = (await ref.get()).data();
    if (!d) throw httpError(404, "That purchase is not found.");
    return { ref, kind: "Purchase", meta: { date: d.date || "", jv: d.jvNo || "", party: d.supplierName || "", amount: d.total, ref: d.purNo || "" } };
  }
  if (refKind === "expense") {
    await staffActs(staff, "accounting", "add");
    const ref = db.doc(`expenses/${refId}`);
    const d = (await ref.get()).data();
    if (!d) throw httpError(404, "That expense is not found.");
    return { ref, kind: "Expense", meta: { date: d.date || "", jv: d.jvNo || "", party: d.payee || d.accountName || "", amount: d.amount, ref: "" } };
  }
  if (refKind === "voucher") {
    await staffActs(staff, "accounting", "edit");
    const jvNo = String(refId || "");
    const v = await db.collection("journal").where("jvNo", "==", jvNo).limit(1).get();
    if (v.empty) throw httpError(404, `No voucher ${jvNo}.`);
    const e = v.docs[0].data();
    return { ref: null, jvNo, kind: "Voucher", meta: { date: e.date || "", jv: jvNo, party: e.memo || "", amount: e.debit || 0, ref: "" } };
  }
  throw httpError(400, "Unknown document.");
}

/** Saves bills: files go to Drive and the Bills tab; the purchase, expense or voucher keeps the link. */
export async function storeBills(staff, body) {
  const bills = checkFiles(body.bills);
  const doc = await documentFor(staff, String(body.refKind || ""), String(body.refId || ""));
  const cfg = await sheetsConfig();
  const db = adminDb();
  const links = [];
  for (const b of bills) {
    const saved = await callScript(cfg, { action: "bill", bill: { name: b.name, data: b.data }, meta: { ...doc.meta, kind: doc.kind, uploadedBy: staff.name } });
    const link = { fileId: saved.id, name: b.name, type: b.type, size: b.size, uploadedBy: staff.name, uploadedAt: new Date() };
    // Each file is linked as soon as it is saved, so a later failure does not lose the ones already stored.
    if (doc.kind === "Voucher") {
      await db.collection("voucherFiles").add({ jvNo: doc.jvNo, ...link, by: staff.name, byUid: staff.uid, at: FieldValue.serverTimestamp() });
    } else {
      await doc.ref.update({ billLinks: FieldValue.arrayUnion(link) });
    }
    links.push(link);
  }
  await db.collection("audit").add({
    action: "bill.upload", by: staff.name, byUid: staff.uid, details: { kind: doc.kind, ref: String(body.refId || ""), files: links.map((l) => l.name) }, at: FieldValue.serverTimestamp(),
  });
  return { ok: true, links };
}

/** Returns one stored bill for viewing or printing. Staff who see purchases or accounting may open bills. */
export async function openBill(staff, body) {
  const ok = await staffActs(staff, "purchasing", "view").then(() => true, () => false)
    || await staffActs(staff, "accounting", "view").then(() => true, () => false);
  if (!ok) throw httpError(403, "Your role does not allow this.");
  const fileId = String(body.fileId || "");
  if (!DRIVE_ID.test(fileId)) throw httpError(400, "That bill is not found.");
  const cfg = await sheetsConfig();
  const json = await callScript(cfg, { action: "file", fileId });
  return { ok: true, name: json.name, type: json.type, data: json.data };
}
