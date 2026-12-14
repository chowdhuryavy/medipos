// Night close: once a day is closed, its POS records (sales, returns, voids and cash shifts) are frozen.
// Only someone with Close day or Reopen day (Night close on the Role access screen) can change that.
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "./firebase-admin.js";
import { httpError } from "./errors.js";
import { localNow } from "./report-job.js";

const DEFAULT_TZ = "Asia/Qatar";
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/** Refuses a change to a closed day. Called inside the till's transactions, before any write. */
export async function assertDayOpen(tx, db, date) {
  if (!date || typeof date !== "string") return;
  const snap = await tx.get(db.doc(`nightCloses/${date}`));
  if (snap.exists && snap.data().status === "closed") {
    throw httpError(409, `${date} is closed by night close, so it cannot be changed. Someone with Reopen day must reopen it first.`);
  }
}

async function summarize(db, date) {
  const [sales, returns] = await Promise.all([
    db.collection("sales").where("date", "==", date).get(),
    db.collection("returns").where("date", "==", date).get(),
  ]);
  const byMethod = {};
  let gross = 0;
  for (const d of sales.docs) {
    const s = d.data();
    const total = Number(s.total) || 0;
    gross += total;
    const key = s.payment || "other";
    byMethod[key] = round2((byMethod[key] || 0) + total);
  }
  let refunds = 0, voids = 0;
  for (const d of returns.docs) {
    const r = d.data();
    if (r.type === "void") voids += Number(r.total) || 0;
    else refunds += Number(r.total) || 0;
  }
  gross = round2(gross); refunds = round2(refunds); voids = round2(voids);
  return { sales: sales.size, gross, returns: refunds, voids, net: round2(gross - refunds - voids), byMethod };
}

/** Closes or reopens one business day. body: { op: "close" | "reopen", date, reason }. canDo(page, act) checks the role's buttons. */
export async function processNightClose(staff, body, canDo) {
  const op = body.op === "reopen" ? "reopen" : body.op === "close" ? "close" : "";
  if (!op) throw httpError(400, "Choose close or reopen.");
  const date = String(body.date || "");
  if (!DATE.test(date)) throw httpError(400, "Choose the day first.");
  const db = adminDb();
  const general = (await db.doc("settings/general").get()).data() || {};
  const today = localNow(new Date(), general.timezone || DEFAULT_TZ).date;
  if (date > today) throw httpError(400, "A day can be closed only up to today.");
  const ref = db.doc(`nightCloses/${date}`);
  const who = { by: staff.name, byUid: staff.uid };

  if (op === "close") {
    if (!(await canDo("nightclose", "closeDay"))) throw httpError(403, "You do not have permission to close a day.");
    const openShift = await db.collection("shifts").where("status", "==", "open").limit(1).get();
    if (!openShift.empty) throw httpError(409, "Close the open cash shift first, then close the day.");
    const summary = await summarize(db, date);
    const warnings = Array.isArray(body.warnings) ? body.warnings.map((w) => String(w).slice(0, 200)).slice(0, 20) : [];
    return db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (snap.exists && snap.data().status === "closed") throw httpError(409, `${date} is already closed.`);
      const history = [...((snap.exists && snap.data().history) || []), { action: "closed", at: new Date().toISOString(), ...who, ...(warnings.length ? { warnings } : {}) }];
      tx.set(ref, { date, status: "closed", summary, closedAt: FieldValue.serverTimestamp(), ...who, history });
      tx.set(db.collection("audit").doc(), { action: "nightclose.close", ...who, details: { date, sales: summary.sales, net: summary.net, warnings }, at: FieldValue.serverTimestamp() });
      return { ok: true, date, status: "closed", summary };
    });
  }

  if (!(await canDo("nightclose", "reopenDay"))) throw httpError(403, "You do not have permission to reopen a day.");
  const reason = String(body.reason || "").trim();
  if (reason.length < 3) throw httpError(400, "Write the reason for reopening (at least 3 letters).");
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists || snap.data().status !== "closed") throw httpError(400, `${date} is not closed.`);
    const history = [...(snap.data().history || []), { action: "reopened", reason, at: new Date().toISOString(), ...who }];
    tx.update(ref, { status: "reopened", history, reopenedAt: FieldValue.serverTimestamp(), reopenedBy: staff.name, reopenedByUid: staff.uid });
    tx.set(db.collection("audit").doc(), { action: "nightclose.reopen", ...who, details: { date, reason }, at: FieldValue.serverTimestamp() });
    return { ok: true, date, status: "reopened" };
  });
}
