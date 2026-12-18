import { shopZone, shiftISO } from "../js/timezones.js";
import { businessDateFrom, clampToStart, isDay, RECORD_WINDOW_DAYS, clockBusinessDate, nightRunDue } from "../js/business-date.js";
// Night close: once a day is closed, its POS records (sales, returns, voids and cash shifts) are frozen.
// Only someone with Close day or Reopen day (Night close on the Role access screen) can change that.
import { FieldValue, FieldPath } from "firebase-admin/firestore";
import { adminDb } from "./firebase-admin.js";
import { httpError } from "./errors.js";
import { localNow } from "./report-job.js";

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

const fromISO = (iso) => { const [y, m, d] = String(iso).split("-"); return `${d}/${m}/${y}`; };

/** Closed days after this date (latest first). A day can be reopened only when none of them is still closed. */
async function closedAfter(db, date) {
  const snap = await db.collection("nightCloses").where(FieldPath.documentId(), ">", date).get();
  return snap.docs.filter((d) => d.data().status === "closed").map((d) => d.id).sort().reverse();
}

/** Closes or reopens one business day. body: { op: "close" | "reopen", date, reason }. canDo(page, act) checks the role's buttons. */
export async function processNightClose(staff, body, canDo) {
  const op = body.op === "reopen" ? "reopen" : body.op === "close" ? "close" : "";
  if (!op) throw httpError(400, "Choose close or reopen.");
  const date = String(body.date || "");
  if (!DATE.test(date)) throw httpError(400, "Choose the day first.");
  const db = adminDb();
  const general = (await db.doc("settings/general").get()).data() || {};
  const today = localNow(new Date(), shopZone(general)).date;
  // Closing follows the business date, which can be ahead of the calendar after an earlier close (for example business 19 while the calendar is 18).
  const business = await currentBusinessDate(db, general, new Date());
  // Both closing and reopening may reach the business date (it can be ahead of the calendar). A reopen still needs a closed day.
  const limit = business > today ? business : today;
  if (date > limit) throw httpError(400, "A day can be closed only up to the business date.");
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
  const later = await closedAfter(db, date);
  if (later.length) throw httpError(409, `${fromISO(date)} can be reopened only after the later closed days are reopened, latest first: ${later.map(fromISO).join(", ")}.`);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists || snap.data().status !== "closed") throw httpError(400, `${date} is not closed.`);
    const history = [...(snap.data().history || []), { action: "reopened", reason, at: new Date().toISOString(), ...who }];
    tx.update(ref, { status: "reopened", history, reopenedAt: FieldValue.serverTimestamp(), reopenedBy: staff.name, reopenedByUid: staff.uid });
    tx.set(db.collection("audit").doc(), { action: "nightclose.reopen", ...who, details: { date, reason }, at: FieldValue.serverTimestamp() });
    return { ok: true, date, status: "reopened" };
  });
}

/* ───────── Business date and automatic night run ───────── */

const runMinutesOf = (general) => {
  const m = /^(\d{2}):(\d{2})$/.exec(String(general.nightRunTime || ""));
  return m ? Number(m[1]) * 60 + Number(m[2]) : 120;
};

/** The business date, as the app shows it: from the end of day records, or from the clock when there are none. */
export async function currentBusinessDate(db, general, now = new Date()) {
  const tz = shopZone(general);
  const { date: calendar } = localNow(now, tz);
  const snap = await db.collection("nightCloses").where("date", ">=", shiftISO(calendar, -RECORD_WINDOW_DAYS)).get();
  const map = new Map();
  snap.forEach((d) => map.set(d.id, d.data().status));
  const fromRecords = businessDateFrom(map, general.operationStart);
  if (fromRecords) return clampToStart(fromRecords, general.operationStart);
  // No day closed since the operation start date: the start date is still the business date.
  if (isDay(general.operationStart)) return general.operationStart;
  return businessDateOf(now, general, tz);
}

/** The business date: the calendar date, but until the night run time it is still the previous day (clock fallback). */
export function businessDateOf(now, general, tz) {
  const { date, minutes } = localNow(now, tz);
  return clockBusinessDate(date, minutes, runMinutesOf(general), !!general.nightRunEnabled);
}

async function notifyAdmins(db, title, body) {
  await db.collection("notifications").add({ roles: ["admin"], kind: "nightrun", title, body, link: "nightclose", readBy: [], createdBy: "system", createdAt: FieldValue.serverTimestamp() });
}

/** Items the run cannot block on, recorded with the day so the admin can check them. */
async function autoWarnings(db, target) {
  const warnings = [];
  const [bills, approvals, entries, shifts] = await Promise.all([
    db.collection("openBills").limit(500).get(),
    db.collection("approvals").where("status", "in", ["pending", "partly approved"]).get(),
    db.collection("pendingEntries").where("status", "==", "pending").get(),
    db.collection("shifts").where("date", "==", target).get(),
  ]);
  if (bills.size) warnings.push(`${bills.size} open bill(s) in the till`);
  if (approvals.size) warnings.push(`${approvals.size} approval request(s) waiting`);
  if (entries.size) warnings.push(`${entries.size} journal entr${entries.size === 1 ? "y" : "ies"} waiting for approval`);
  for (const d of shifts.docs) {
    const x = d.data();
    if (x.status === "closed" && round2(x.difference) !== 0) warnings.push(`Cash difference ${round2(x.difference)} on ${x.openedBy || "a"} shift`);
  }
  return warnings;
}

/**
 * Called by the scheduler. From the night run time, closes the previous business day automatically.
 * It waits while a cash shift is still open (and tells the admin once), and it never closes a day someone reopened.
 */
export async function runAutoNightRun(now = new Date()) {
  const db = adminDb();
  const general = (await db.doc("settings/general").get()).data() || {};
  if (!general.nightRunEnabled) return { skipped: "automatic night run is off" };
  const tz = shopZone(general);
  const { date, minutes } = localNow(now, tz);
  if (minutes < runMinutesOf(general)) return { skipped: "before the run time" };
  const state = db.doc("settings/nightRunState");
  // The night run's date is also kept on settings/general, which every signed-in person can read, so the Night close
  // screen can warn when the run has not closed the day.
  const markRun = (day) => Promise.all([state.set({ lastRunFor: day }, { merge: true }), db.doc("settings/general").set({ nightRunLastFor: day }, { merge: true })]);
  const st = (await state.get()).data() || {};
  // One day is closed per night: the business date, once for each calendar date.
  if (st.lastRunFor === date) return { skipped: "already ran tonight" };
  const runMinutes = runMinutesOf(general);
  const target = await currentBusinessDate(db, general, now);
  // When the business day opened: the moment the day before it was closed (0 when it was never closed, e.g. the start date).
  const before = await db.doc(`nightCloses/${shiftISO(target, -1)}`).get();
  const openedAtMs = before.exists && before.data().status === "closed" && before.data().closedAt?.toMillis ? before.data().closedAt.toMillis() : 0;
  // Today's run moment: the run time on today's date (seconds ignored).
  const runMomentMs = now.getTime() - (minutes - runMinutes) * 60000;
  if (!nightRunDue({ business: target, calendar: date, runMinutes, openedAtMs, runMomentMs })) {
    return { skipped: `${target} is still running, so the night run leaves it open` };
  }
  const ref = db.doc(`nightCloses/${target}`);
  const cur = await ref.get();
  if (cur.exists && cur.data().status === "closed") {
    await markRun(date);
    return { ok: true, day: target, already: true };
  }
  if (cur.exists && cur.data().status === "reopened") return { skipped: `${target} was reopened by a person, so the automatic run waits for them` };

  const open = await db.collection("shifts").where("status", "==", "open").limit(1).get();
  if (!open.empty) {
    if (st.notifiedFor !== target) {
      await state.set({ notifiedFor: target }, { merge: true });
      await notifyAdmins(db, `Night run waiting for ${target}`, "A cash shift is still open, so the day has not closed yet. Close the shift, then the run will close the day on its next check.");
    }
    return { blocked: "open cash shifts", day: target };
  }

  const warnings = await autoWarnings(db, target);
  const summary = await summarize(db, target);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (snap.exists && snap.data().status === "closed") return;
    const history = [...((snap.exists && snap.data().history) || []), { action: "closed", at: new Date().toISOString(), by: "Automatic night run", byUid: "", warnings }];
    tx.set(ref, { date: target, status: "closed", summary, closedAt: FieldValue.serverTimestamp(), by: "Automatic night run", byUid: "", history });
  });
  await markRun(date);
  await notifyAdmins(db, `Night run closed ${target}`, `Net ${summary.net}. ${warnings.length ? `To check: ${warnings.join("; ")}.` : "Nothing was left open."}`);
  await db.collection("audit").add({ action: "nightclose.auto", by: "Automatic night run", byUid: "", details: { date: target, net: summary.net, warnings }, at: FieldValue.serverTimestamp() });
  return { ok: true, day: target, net: summary.net, warnings: warnings.length };
}
